/**
 * Pure inputs for the {@link import("./MetricSparkline").MetricSparkline} uPlot
 * sparkline. Kept separate from the component so the sample →
 * point-arrays transform is unit-testable without a DOM/canvas.
 */
import type { Severity, SeverityThresholds } from "./monitoringSeverity";

/** A uPlot-ready sparkline data tuple. */
export interface SparklineData {
  /** uPlot data tuple: [x indices, series values]. Nulls are gaps. */
  data: [number[], (number | null)[]];
}

/**
 * Transform a value series into the `[xs, ys]` tuple uPlot needs. The x axis is
 * the sample index (a sparkline has no time axis), so N samples always produce N
 * points; `null` values are preserved as gaps.
 */
export function buildSparklineData(values: (number | null)[]): SparklineData {
  const xs = values.map((_, i) => i);
  const ys = values.slice();
  return { data: [xs, ys] };
}

/**
 * Whether the series has exactly one real sample (#8343). A line needs two
 * points, so a lone sample draws nothing unless it is marked as a dot.
 */
export function isLoneSample(values: Iterable<number | null | undefined>): boolean {
  let n = 0;
  for (const v of values) {
    if (v != null) n += 1;
    if (n > 1) return false;
  }
  return n === 1;
}

/** One colour stop of the line's vertical tone gradient (#9937). */
export interface ToneStop {
  /** Where the stop sits, from the top of the scale (0) to its bottom (1). */
  offset: number;
  /** The band the line takes from here. */
  tone: Severity;
}

/** Where `value` sits on a `[min, max]` scale, from the top (0) to the bottom (1). */
function fromTop(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.min(1, Math.max(0, (max - value) / (max - min)));
}

/**
 * The hard colour stops that tone the line by band (#9937): the part above the
 * critical threshold red, between warn and critical amber, the rest the normal
 * tone. Paired stops at one offset make a sharp edge, not a blend, so a red-zone
 * reading reads red even where it lies on the guides. When both thresholds
 * meet, red starts where amber would.
 */
export function thresholdToneStops(
  min: number,
  max: number,
  thresholds: SeverityThresholds
): ToneStop[] {
  const critical = fromTop(thresholds.critical, min, max);
  const stops: ToneStop[] = [
    { offset: 0, tone: "critical" },
    { offset: critical, tone: "critical" },
  ];
  if (thresholds.warning < thresholds.critical) {
    const warning = fromTop(thresholds.warning, min, max);
    stops.push(
      { offset: critical, tone: "warning" },
      { offset: warning, tone: "warning" },
      { offset: warning, tone: "normal" }
    );
  } else {
    stops.push({ offset: critical, tone: "normal" });
  }
  stops.push({ offset: 1, tone: "normal" });
  return stops;
}
