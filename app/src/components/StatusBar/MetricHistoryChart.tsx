import { useId, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { progressToneClass } from "@/components/ui/Progress";
import { MetricSparkline } from "./MetricSparkline";
import {
  blockSummary,
  formatAgo,
  sampleReadout,
  scaleLabel,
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

/** Where a guide at `value` sits in the plot: the sparkline's y scale, inside its padding. */
function guideTop(value: number, min: number, max: number): string {
  const frac = max > min ? clamp((max - value) / (max - min), 0, 1) : 0;
  return `calc(${PLOT_PADDING}px + (100% - ${2 * PLOT_PADDING}px) * ${frac})`;
}

/**
 * The View history chart for one metric (#9207): the shared
 * {@link MetricSparkline} with what makes it readable as history — the top of
 * its y scale (a label over a faint line at the top of the plot), faint warn
 * and critical guides at the user's thresholds on a percentage chart (#9341),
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
      <span className="metric-history__scale" aria-hidden="true" data-testid={`${testId}-scale`}>
        {scaleLabel(block)}
      </span>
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
        <MetricSparkline
          values={block.values}
          min={block.min}
          max={block.max}
          height={height}
          ariaLabel={summary}
          frozen={frozen}
        />
        {guides.map((guide) => (
          <span
            key={guide.severity}
            className={`metric-history__guide metric-history__guide--${guide.severity} ${progressToneClass(frozen ? "neutral" : guide.severity)}`}
            style={{ top: guideTop(guide.value, block.min, block.max) }}
            aria-hidden="true"
            data-testid={`${testId}-guide-${guide.severity}`}
            data-value={guide.value}
          >
            <span className="metric-history__guide-label">{guide.value}%</span>
          </span>
        ))}
        {markerLeft && (
          <span
            className="metric-history__marker"
            style={{ left: markerLeft }}
            aria-hidden="true"
          />
        )}
      </div>
      <div className="metric-history__axis" aria-hidden="true">
        <span data-testid={`${testId}-axis-start`}>
          {formatAgo(block.values.length, intervalMs, sinceLastMs)}
        </span>
        <span className="metric-history__readout" data-testid={`${testId}-readout`}>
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
