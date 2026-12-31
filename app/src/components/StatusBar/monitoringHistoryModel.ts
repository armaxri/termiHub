/**
 * Pure model for the monitoring history panel. Turns the rolling
 * {@link MonitorHistories} into an ordered list of metric "blocks" — each a
 * labelled series with its own y-range and unit — so the panel component is a
 * thin render over testable data rather than carrying the shaping logic itself.
 */

import type { MonitorHistories, MonitorMetricKey } from "@/store/useMonitorHistory";
import { formatRate } from "@/utils/formatters";
import { diskLabel } from "./diskMount";
import { severity, type Severity, type SeverityThresholds } from "./monitoringSeverity";

/** How a metric's value should be formatted / y-scaled. */
export type MetricUnit = "percent" | "rate";

/** A single chart block in the monitoring history panel. */
export interface MetricBlock {
  /** Which tracked metric this block renders. */
  key: MonitorMetricKey;
  /** Human-readable label (e.g. "CPU", "Net ↓"). */
  label: string;
  /** Percentage vs. byte-rate — drives formatting and axis scaling. */
  unit: MetricUnit;
  /** The rolling values (oldest first); `null` entries are gaps. */
  values: (number | null)[];
  /** Y-axis lower bound. */
  min: number;
  /** Y-axis upper bound. */
  max: number;
  /** True once at least one real (non-null) sample exists. */
  hasData: boolean;
}

/** The latest non-null value in a series, or `null` when there is none. */
export function latestValue(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const v = values[i];
    if (v != null) return v;
  }
  return null;
}

/** Whether a series carries any real (non-null) sample. */
export function hasSamples(values: (number | null)[]): boolean {
  return values.some((v) => v != null);
}

/** Fewest real samples a line can be drawn through (#8343). */
export const MIN_TREND_SAMPLES = 2;

/** How many real (non-null) samples a series carries. */
export function sampleCount(values: (number | null)[]): number {
  return values.reduce<number>((n, v) => (v != null ? n + 1 : n), 0);
}

/**
 * Whether a series has enough samples to draw a line (#8343). With a single
 * reading there is no line yet: the panel says so instead of a blank chart.
 */
export function hasTrend(values: (number | null)[]): boolean {
  return sampleCount(values) >= MIN_TREND_SAMPLES;
}

/** Smallest network y-axis span (1 KiB/s) so a quiet link stays readable. */
const MIN_RATE_MAX = 1024;
/** Multiplicative headroom above the peak rate. */
const RATE_HEADROOM = 1.2;

/**
 * A y-axis upper bound for a shared network scale: the peak of both series with
 * headroom, floored so an idle link does not collapse to a zero-height range.
 * rx and tx share one scale so the two charts read as comparable.
 */
export function networkMax(rx: (number | null)[], tx: (number | null)[]): number {
  let peak = 0;
  for (const v of [...rx, ...tx]) {
    if (v != null && v > peak) peak = v;
  }
  return Math.max(MIN_RATE_MAX, Math.ceil(peak * RATE_HEADROOM));
}

/**
 * Build the ordered metric blocks for the panel. Swap is included only when the
 * host actually has swap history (a swapless host records only gaps), matching
 * the status bar's "hide Swap when absent" rule. The Disk block names the
 * filesystem it measures (#9209); an unknown mount reads as `/`.
 */
export function buildMetricBlocks(
  histories: MonitorHistories,
  diskMount?: string | null
): MetricBlock[] {
  const netCeil = networkMax(histories.netRx, histories.netTx);
  const blocks: Omit<MetricBlock, "hasData">[] = [
    { key: "cpu", label: "CPU", unit: "percent", values: histories.cpu, min: 0, max: 100 },
    { key: "memory", label: "Memory", unit: "percent", values: histories.memory, min: 0, max: 100 },
    {
      key: "disk",
      label: diskLabel(diskMount),
      unit: "percent",
      values: histories.disk,
      min: 0,
      max: 100,
    },
  ];
  if (hasSamples(histories.swap)) {
    blocks.push({
      key: "swap",
      label: "Swap",
      unit: "percent",
      values: histories.swap,
      min: 0,
      max: 100,
    });
  }
  blocks.push(
    { key: "netRx", label: "Net ↓", unit: "rate", values: histories.netRx, min: 0, max: netCeil },
    { key: "netTx", label: "Net ↑", unit: "rate", values: histories.netTx, min: 0, max: netCeil }
  );
  return blocks.map((b) => ({ ...b, hasData: hasSamples(b.values) }));
}

/** Most leading samples {@link alignBlockStarts} trims (a priming gap or two). */
export const MAX_ALIGN_TRIM = 2;

/** Index of the first real sample in `values`, or `values.length` when none. */
function firstSampleIndex(values: (number | null)[]): number {
  const i = values.findIndex((v) => v != null);
  return i === -1 ? values.length : i;
}

/**
 * Trim the blocks to one shared start (#5840) so the host menu's compact
 * sparklines read on one time axis. Rate metrics (CPU, Net) have no value on
 * the first sample, so their lines began a step later than Memory and Disk;
 * cutting every series at the latest first sample starts all lines at the left
 * edge together. Blocks without data are left out of the cut and kept as-is.
 * The cut is bounded by {@link MAX_ALIGN_TRIM}: it absorbs priming gaps, never
 * throws away real history because one metric started much later.
 */
export function alignBlockStarts(blocks: MetricBlock[]): MetricBlock[] {
  const starts = blocks.filter((b) => b.hasData).map((b) => firstSampleIndex(b.values));
  if (starts.length === 0) return blocks;
  const start = Math.min(MAX_ALIGN_TRIM, Math.max(...starts));
  if (start === 0) return blocks;
  return blocks.map((b) => (b.hasData ? { ...b, values: b.values.slice(start) } : b));
}

/** Format one value of a block in its unit: `37%` or `1.2 MB/s` (#9207). */
export function formatMetricValue(unit: MetricUnit, value: number | null): string {
  if (value == null) return "—";
  if (unit === "percent") return `${value.toFixed(0)}%`;
  return formatRate(value) || "0 B/s";
}

/** Peak and average of a series' real samples (#9207). */
export interface SeriesStats {
  /** The highest real sample, or `null` when the series has none. */
  peak: number | null;
  /** The mean of the real samples (gaps are skipped), or `null` when none. */
  average: number | null;
}

/** The peak and average over a series' real samples; gaps do not count (#9207). */
export function seriesStats(values: (number | null)[]): SeriesStats {
  let peak: number | null = null;
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (v == null) continue;
    if (peak == null || v > peak) peak = v;
    sum += v;
    n += 1;
  }
  return { peak, average: n > 0 ? sum / n : null };
}

/**
 * The one way the history panel says a stretch of time (#9341): `45 s`,
 * `1 min 30 s`, `3 min`, `1 h 5 min`. The span line, the axis, the read-out
 * and the screen-reader summary all use it, so one window is never spelled
 * two ways ("Last 1.5 min" over an axis that says "1 min 30 s ago").
 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} s`;
  if (total < 3600) {
    const min = Math.floor(total / 60);
    const rest = total % 60;
    return rest === 0 ? `${min} min` : `${min} min ${rest} s`;
  }
  const hours = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  return min === 0 ? `${hours} h` : `${hours} h ${min} min`;
}

/** How many samples the window holds: the longest series (#9207). */
export function windowLength(blocks: MetricBlock[]): number {
  return blocks.reduce((n, b) => Math.max(n, b.values.length), 0);
}

/**
 * The time a window of `samples` readings covers at the refresh `intervalMs`,
 * said as "Last 3 min · every 2 s" (#9207). The ring holds a fixed number of
 * samples, so the span follows the refresh rate: 90 samples are 3 minutes at
 * 2 s and 15 minutes at 10 s.
 *
 * A frozen monitor (paused, stale, reconnecting, offline; #9341) passes
 * `sinceLastMs`, the time since its last reading: the window then ended that
 * long ago and is said so, "3 min ending 2 min ago · every 2 s", never "Last".
 */
export function formatHistorySpan(
  samples: number,
  intervalMs: number,
  sinceLastMs?: number | null
): string {
  const length = formatDuration((samples * intervalMs) / 1000);
  const every = `every ${formatDuration(intervalMs / 1000)}`;
  if (sinceLastMs == null) return `Last ${length} · ${every}`;
  return `${length} ending ${formatAgo(0, intervalMs, sinceLastMs)} · ${every}`;
}

/**
 * How long ago a reading `stepsBack` samples before the newest was taken, at
 * the refresh `intervalMs`: `now`, `40 s ago`, `2 min ago`, `1 min 20 s ago`.
 *
 * A frozen monitor passes `sinceLastMs`, the time since its newest reading
 * (#9341): every age grows by it, and the newest is never "now" (at least
 * `1 s ago`), because nothing new is arriving.
 */
export function formatAgo(
  stepsBack: number,
  intervalMs: number,
  sinceLastMs?: number | null
): string {
  const frozen = sinceLastMs != null;
  const seconds = Math.round((stepsBack * intervalMs + (frozen ? sinceLastMs : 0)) / 1000);
  if (!frozen && seconds <= 0) return "now";
  return `${formatDuration(Math.max(1, seconds))} ago`;
}

/**
 * The read-out for one point of a block: "CPU 88% · 40 s ago" (#9207). A gap
 * (frozen, paused or not yet primed) says "no reading" instead of a value.
 * `sinceLastMs` ages a frozen monitor's points from its last reading (#9341).
 */
export function sampleReadout(
  block: MetricBlock,
  index: number,
  intervalMs: number,
  sinceLastMs?: number | null
): string {
  const value = block.values[index];
  const ago = formatAgo(block.values.length - 1 - index, intervalMs, sinceLastMs);
  const shown = value == null ? "no reading" : formatMetricValue(block.unit, value);
  return `${block.label} ${shown} · ${ago}`;
}

/**
 * The top of a block's y scale, said on the chart (#9207): percent charts run
 * to `100%`; rate charts scale to their own peak, so the label states it
 * (`max 1.2 MB/s`) and a flat line at 2 KB/s never reads like one at 200 MB/s.
 */
export function scaleLabel(block: MetricBlock): string {
  return block.unit === "percent" ? "100%" : `max ${formatMetricValue("rate", block.max)}`;
}

/**
 * A block's latest, peak and average, as the header shows them:
 * "37% · peak 92% · avg 41%" (#9207).
 */
export function formatBlockStats(block: MetricBlock): string {
  const latest = formatMetricValue(block.unit, latestValue(block.values));
  const { peak, average } = seriesStats(block.values);
  if (peak == null || average == null || !hasTrend(block.values)) return latest;
  const peakText = formatMetricValue(block.unit, peak);
  return `${latest} · peak ${peakText} · avg ${formatMetricValue(block.unit, average)}`;
}

/**
 * The text a screen reader hears for a block's chart (#9207): what it covers
 * and its latest, peak and average, e.g. "CPU over the last 3 min: latest 37%,
 * peak 92%, average 41%." A frozen monitor's chart says when its window ended
 * (#9341): "CPU over 3 min ending 2 min ago: …".
 */
export function blockSummary(
  block: MetricBlock,
  intervalMs: number,
  sinceLastMs?: number | null
): string {
  const length = formatDuration((block.values.length * intervalMs) / 1000);
  const span =
    sinceLastMs == null
      ? `the last ${length}`
      : `${length} ending ${formatAgo(0, intervalMs, sinceLastMs)}`;
  const latest = formatMetricValue(block.unit, latestValue(block.values));
  const { peak, average } = seriesStats(block.values);
  return (
    `${block.label} over ${span}: latest ${latest}, ` +
    `peak ${formatMetricValue(block.unit, peak)}, ` +
    `average ${formatMetricValue(block.unit, average)}.`
  );
}

/** A warn or critical guide line on a percentage chart (#9341). */
export interface ThresholdGuide {
  /** The band the line starts. */
  severity: Exclude<Severity, "normal">;
  /** Where it sits, in percent. */
  value: number;
}

/**
 * The guide lines a block's chart draws at the user's thresholds (#9341), on
 * the one scale the status bar and the host menu use (#9205): warn and
 * critical on a percentage chart, none on a rate chart. When both thresholds
 * are the same, red starts where amber would, so only the critical line shows.
 */
export function thresholdGuides(
  block: MetricBlock,
  thresholds: SeverityThresholds
): ThresholdGuide[] {
  if (block.unit !== "percent") return [];
  const critical: ThresholdGuide = { severity: "critical", value: thresholds.critical };
  if (thresholds.warning >= thresholds.critical) return [critical];
  return [{ severity: "warning", value: thresholds.warning }, critical];
}

/** A shaded band on a percentage chart, from a threshold up to the next (#9937). */
export interface ThresholdBand {
  /** The band's tone. */
  severity: Exclude<Severity, "normal">;
  /** Its lower edge, in percent: the threshold. */
  from: number;
  /** Its upper edge, in percent: the next threshold, or the top of the scale. */
  to: number;
}

/**
 * The bands a chart shades above its guides (#9937): amber from the warn
 * threshold up to the critical one, red from there to the top of the scale.
 * A faint band reads as a zone where two dashed lines a few pixels apart did not.
 */
export function thresholdBands(guides: ThresholdGuide[], max: number): ThresholdBand[] {
  return guides.map((guide, i) => ({
    severity: guide.severity,
    from: guide.value,
    to: Math.max(guide.value, guides[i + 1]?.value ?? max),
  }));
}

/** The least vertical room (px) a guide label needs from the one below it. */
export const GUIDE_LABEL_MIN_GAP_PX = 12;

/**
 * The guides whose labels fit (#9937). Labels go up from the warn guide; one
 * that would sit closer than {@link GUIDE_LABEL_MIN_GAP_PX} to the label below
 * it is dropped, so the default 90% and 95% (about 3 px apart on a 64 px chart)
 * show one band label, "90%", instead of two on top of each other. The legend
 * above the charts still names both.
 */
export function labelledGuides(
  guides: ThresholdGuide[],
  min: number,
  max: number,
  plotHeightPx: number
): ThresholdGuide[] {
  if (max <= min) return guides.slice(0, 1);
  const pxPerUnit = plotHeightPx / (max - min);
  const kept: ThresholdGuide[] = [];
  for (const guide of guides) {
    const below = kept[kept.length - 1];
    if (below && (guide.value - below.value) * pxPerUnit < GUIDE_LABEL_MIN_GAP_PX) continue;
    kept.push(guide);
  }
  return kept;
}

/** The label at the bottom of a block's scale (#9937): "0%" for percent, none for rates. */
export function scaleMinLabel(block: MetricBlock): string | null {
  return block.unit === "percent" ? "0%" : null;
}

/**
 * The severity of a block's latest reading on the shared scale (#9341), the
 * band the host menu's bar for it shows. A rate, or a block with no reading,
 * is normal.
 */
export function blockSeverity(block: MetricBlock, thresholds: SeverityThresholds): Severity {
  if (block.unit !== "percent") return "normal";
  const latest = latestValue(block.values);
  return latest == null ? "normal" : severity(latest, thresholds);
}
