import { useId, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import "@/components/charts/charts.css";
import { progressToneClass } from "@/components/ui/Progress";
import { MetricSparkline } from "./MetricSparkline";
import {
  blockSummary,
  formatAgo,
  labelledGuides,
  sampleReadout,
  scaleLabel,
  scaleMinLabel,
  thresholdBands,
  thresholdGuides,
  type MetricBlock,
} from "./monitoringHistoryModel";
import { DEFAULT_SEVERITY_THRESHOLDS, type SeverityThresholds } from "./monitoringSeverity";

/** Props for {@link MetricHistoryChart}. */
export interface MetricHistoryChartProps {
  /** The metric to chart. */
  block: MetricBlock;
  /** The refresh interval the samples were taken at, in ms. */
  intervalMs: number;
  /** Chart height in pixels. */
  height: number;
  /** The shared severity scale the warn and critical guides sit on (#9341). */
  thresholds?: SeverityThresholds;
  /**
   * The monitor is frozen (paused, stale, reconnecting, offline; #9341): the
   * line and the guides take the neutral tone, like the host menu's sparklines.
   */
  frozen?: boolean;
  /**
   * How long ago a frozen monitor's newest reading arrived, in ms (#9341): the
   * axis ends at that age instead of "now". `null`/omitted while live.
   */
  sinceLastMs?: number | null;
}

/** The sparkline's inner padding (px) each side; points sit inside it. */
const PLOT_PADDING = 2;

/** Clamp `n` into `[lo, hi]`. */
function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** Where `value` sits on the sparkline's y scale, from the top (0) to the bottom (1). */
function fromTop(value: number, min: number, max: number): number {
  return max > min ? clamp((max - value) / (max - min), 0, 1) : 0;
}

/** The CSS offset of `frac` (from the top) inside the plot's padding. */
function plotOffset(frac: number): string {
  return `calc(${PLOT_PADDING}px + (100% - ${2 * PLOT_PADDING}px) * ${frac})`;
}

/**
 * The View history chart for one metric (#9207): the shared
 * {@link MetricSparkline} with what makes it readable as history — its y scale
 * (100% and 0% beside a percentage plot, the max over a rate plot; #9937),
 * faint amber and red zones from the user's thresholds up on a percentage chart
 * (#9341), the line toned amber or red where it runs through them, and the
 * threshold labels beside the plot, one where two would collide (#9937),
 * a time axis from the start of the window to "now" (or, frozen, to the last
 * reading's age), and a read-out of one point's value and age. Hover the chart, or focus it and use
 * the arrow keys (Home/End jump to the ends, Escape clears), to read a point.
 * A screen reader hears the chart's span, latest, peak and average, and the
 * read-out as the slider's value text. The host menu's compact sparklines stay
 * plain; only the panel gets this.
 */
export function MetricHistoryChart({
  block,
  intervalMs,
  height,
  thresholds = DEFAULT_SEVERITY_THRESHOLDS,
  frozen = false,
  sinceLastMs = null,
}: MetricHistoryChartProps) {
  const [index, setIndex] = useState<number | null>(null);
  const summaryId = useId();
  const last = block.values.length - 1;
  const shown = index == null ? null : clamp(index, 0, last);
  const readout = shown == null ? null : sampleReadout(block, shown, intervalMs, sinceLastMs);
  const summary = blockSummary(block, intervalMs, sinceLastMs);
  const guides = thresholdGuides(block, thresholds);
  const bands = thresholdBands(guides, block.max);
  const labels = labelledGuides(guides, block.min, block.max, height - 2 * PLOT_PADDING);
  const percent = block.unit === "percent";
  const minLabel = scaleMinLabel(block);
  const testId = `monitoring-history-${block.key}`;

  const pickFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const plotWidth = rect.width - 2 * PLOT_PADDING;
    if (plotWidth <= 0 || last < 0) return;
    const frac = clamp((event.clientX - rect.left - PLOT_PADDING) / plotWidth, 0, 1);
    setIndex(Math.round(frac * last));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = shown ?? last;
    let next: number | null;
    switch (event.key) {
      case "ArrowLeft":
        next = shown == null ? last : from - 1;
        break;
      case "ArrowRight":
        next = shown == null ? last : from + 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "Escape":
        if (shown == null) return;
        next = null;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    setIndex(next == null ? null : clamp(next, 0, last));
  };

  const markerLeft =
    shown == null || last <= 0
      ? undefined
      : `calc(${PLOT_PADDING}px + (100% - ${2 * PLOT_PADDING}px) * ${shown / last})`;

  return (
    <div className="metric-history">
      {!percent && (
        <span className="metric-history__scale" aria-hidden="true" data-testid={`${testId}-scale`}>
          {scaleLabel(block)}
        </span>
      )}
      <div className="metric-history__frame">
        {/* The y axis: a percent scale's 100% and 0%, beside the plot (#9937). */}
        <div className="metric-history__y-axis" aria-hidden="true">
          {percent && (
            <span className="metric-history__y-max" data-testid={`${testId}-scale`}>
              {scaleLabel(block)}
            </span>
          )}
          {minLabel && (
            <span className="metric-history__y-min" data-testid={`${testId}-scale-min`}>
              {minLabel}
            </span>
          )}
        </div>
        <div
          className="metric-history__plot"
          tabIndex={0}
          role="slider"
          aria-label={`${block.label} history`}
          aria-describedby={summaryId}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, last)}
          aria-valuenow={shown ?? Math.max(0, last)}
          aria-valuetext={readout ?? summary}
          onPointerMove={pickFromPointer}
          onPointerLeave={() => setIndex(null)}
          onBlur={() => setIndex(null)}
          onKeyDown={onKeyDown}
          data-testid={`${testId}-chart`}
        >
          {/* Faint zones under the line: amber from warn, red from critical (#9937). */}
          {bands.map((band) => (
            <span
              key={band.severity}
              className={`metric-history__guide metric-history__guide--${band.severity} ${progressToneClass(frozen ? "neutral" : band.severity)}`}
              style={{
                top: plotOffset(fromTop(band.to, block.min, block.max)),
                bottom: plotOffset(1 - fromTop(band.from, block.min, block.max)),
              }}
              aria-hidden="true"
              data-testid={`${testId}-guide-${band.severity}`}
              data-value={band.from}
            />
          ))}
          <MetricSparkline
            values={block.values}
            min={block.min}
            max={block.max}
            height={height}
            ariaLabel={summary}
            frozen={frozen}
            thresholds={percent ? thresholds : undefined}
          />
          {markerLeft && (
            <span
              className="metric-history__marker"
              style={{ left: markerLeft }}
              aria-hidden="true"
            />
          )}
        </div>
        {/* The threshold labels, beside the plot so they never sit on the line. */}
        <div className="metric-history__guide-labels" aria-hidden="true">
          {labels.map((guide) => (
            <span
              key={guide.severity}
              className={`metric-history__guide-label ${progressToneClass(frozen ? "neutral" : guide.severity)}`}
              style={{ top: plotOffset(fromTop(guide.value, block.min, block.max)) }}
              data-testid={`${testId}-guide-label-${guide.severity}`}
            >
              {guide.value}%
            </span>
          ))}
        </div>
      </div>
      <div className="metric-history__axis" aria-hidden="true">
        <span data-testid={`${testId}-axis-start`}>
          {formatAgo(block.values.length, intervalMs, sinceLastMs)}
        </span>
        <span className="metric-history__readout chart-readout" data-testid={`${testId}-readout`}>
          {readout}
        </span>
        <span data-testid={`${testId}-axis-end`}>{formatAgo(0, intervalMs, sinceLastMs)}</span>
      </div>
      <span id={summaryId} className="sr-only" data-testid={`${testId}-summary`}>
        {summary}
      </span>
    </div>
  );
}
