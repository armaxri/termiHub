/**
 * The one way termiHub states a metric over time (#10074): the numbers a chart
 * header gives ("12.2ms · peak 14.6ms · avg 12.9ms"), the read-out of one
 * point ("CPU 92% · 28 s ago"), and how a stretch of time is said. Both
 * Monitoring ▸ View history and the Ping / HTTP monitor charts use it, so the
 * two can't drift into two layouts again.
 */

/** What a point without a value reads as (a gap, a lost reply). */
export const NO_READING = "no reading";

/** The latest non-null value in a series, or `null` when there is none. */
export function latestValue(values: (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const v = values[i];
    if (v != null) return v;
  }
  return null;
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
 * A series' latest, peak and average, as a chart header shows them:
 * "37% · peak 92% · avg 41%" (#9207, #10074). With a single reading there is
 * no line yet, so only the latest value is said; with none, a dash.
 *
 * @param values The series, oldest first; `null` entries are gaps.
 * @param format Formats one value in the series' unit.
 */
export function formatSeriesStats(
  values: (number | null)[],
  format: (value: number) => string
): string {
  const latest = latestValue(values);
  if (latest == null) return "—";
  const { peak, average } = seriesStats(values);
  if (peak == null || average == null || !hasTrend(values)) return format(latest);
  return `${format(latest)} · peak ${format(peak)} · avg ${format(average)}`;
}

/**
 * The read-out of one point on a chart: "CPU 92% · 28 s ago" (#9207, #10074).
 * A point without a value says {@link NO_READING}.
 *
 * @param label What the series measures.
 * @param value The point's formatted value, or `null` for a gap.
 * @param when Where the point sits on the x axis ("28 s ago", "4 s").
 */
export function formatPointReadout(label: string, value: string | null, when: string): string {
  return `${label} ${value ?? NO_READING} · ${when}`;
}
