import { resolveUiLocale } from "@/utils/locale";
import { clock } from "@/utils/clock";

/**
 * Format a number for display using the app's resolved UI locale
 * ({@link resolveUiLocale}), so the decimal separator and digit grouping follow
 * the user's locale (e.g. `1,024.0` in `en-US`, `1.024,0` in `de-DE`) instead of
 * an unconditional English `.`-decimal / no-grouping `.toFixed()`.
 *
 * `resolveUiLocale()` is always a valid BCP-47 tag, so the `Intl.NumberFormat`
 * constructor can never throw on a `C`/`POSIX` locale — see `utils/locale.ts`.
 * Passing `navigator.language` raw here would reintroduce that crash (#2646).
 */
function formatNumber(value: number, minFractionDigits: number, maxFractionDigits: number): string {
  return new Intl.NumberFormat(resolveUiLocale(), {
    minimumFractionDigits: minFractionDigits,
    maximumFractionDigits: maxFractionDigits,
  }).format(value);
}

/**
 * A whole count in the UI locale's digit grouping: `1,000` in `en-US`,
 * `1.000` in `de-DE` (#9457).
 */
export function formatCount(value: number): string {
  return formatNumber(value, 0, 0);
}

/** Binary byte-size units, ascending. Also the `maxUnit` cap values. */
const BYTE_UNITS = ["B", "KB", "MB", "GB"] as const;
/** A binary byte-size unit label. */
export type ByteUnit = (typeof BYTE_UNITS)[number];

/** Options for {@link formatBytes}. */
export interface FormatBytesOptions {
  /**
   * Largest unit to scale up to. Defaults to `"GB"`. Pass `"MB"` to cap the
   * readout at megabytes (e.g. the embedded-server stats line, which never wants
   * a `GB` suffix).
   */
  maxUnit?: ByteUnit;
}

/**
 * Format a byte count to a human-readable, locale-aware string.
 *
 * The unit label (`B`/`KB`/`MB`/`GB`) stays as-is, but the numeric part is
 * rendered through the shared locale-aware {@link formatNumber} so grouping and
 * the decimal separator follow the UI locale. Bytes are shown as a whole number;
 * larger units keep one fractional digit (`1.5 KB`, `5.0 MB`).
 *
 * Guarded against a missing/invalid input: `undefined`, `null`, `NaN`, a
 * non-finite value, or a negative count all yield an empty string rather than
 * the old `"NaN GB"` (#2798) — call sites can treat `""` as "size unknown" and
 * render nothing. A real `0` still formats as `"0 B"`.
 */
export function formatBytes(
  bytes: number | null | undefined,
  options: FormatBytesOptions = {}
): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  const maxIndex = options.maxUnit ? BYTE_UNITS.indexOf(options.maxUnit) : BYTE_UNITS.length - 1;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < maxIndex) {
    value /= 1024;
    unit += 1;
  }
  // Bytes: integer. Larger units: exactly one fractional digit (keeps "5.0 MB").
  const digits = unit === 0 ? 0 : 1;
  return `${formatNumber(value, digits, digits)} ${BYTE_UNITS[unit]}`;
}

/** Binary byte-rate units, ascending. */
const RATE_UNITS = ["B/s", "KB/s", "MB/s", "GB/s"] as const;

/**
 * Format a byte/sec throughput as a compact, locale-aware human-readable rate
 * (e.g. `112 KB/s`). Returns an empty string for a missing or non-positive rate
 * so callers can render nothing.
 *
 * Precision is adaptive: the base unit (`B/s`) and any value `>= 100` are shown
 * as a whole number; smaller scaled values keep up to one fractional digit but
 * drop a trailing zero (`1 KB/s`, `1.5 KB/s`) — matching the transfer-queue
 * readout this consolidates.
 */
export function formatRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec == null || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  let value = bytesPerSec;
  let unit = 0;
  while (value >= 1024 && unit < RATE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const maxDigits = value >= 100 || unit === 0 ? 0 : 1;
  return `${formatNumber(value, 0, maxDigits)} ${RATE_UNITS[unit]}`;
}

/**
 * Format an elapsed duration in whole seconds as a compact readout that rolls
 * over cleanly at each scale (#2859), so a long span never overflows a single
 * unit (e.g. the old `"120m 00s"` for two hours). Buckets:
 *
 * - `< 60s` → `"45s"`
 * - `< 60m` → `"5m 03s"` (minutes + zero-padded seconds)
 * - `< 24h` → `"2h 05m"` (hours + zero-padded minutes; seconds dropped — at the
 *   hour scale they add noise to an ETA/elapsed label rather than precision)
 * - `>= 24h` → `"1d 03h"` (days + zero-padded hours)
 *
 * Kept as literal digits (not locale-formatted): the values are small integer
 * counts with an intentional zero-padded shape on the trailing unit, where
 * locale grouping/decimals do not apply. The leading unit is unpadded.
 */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    return `${hours}h ${String(mins).padStart(2, "0")}m`;
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return `${days}d ${String(hours).padStart(2, "0")}h`;
}

/**
 * Format a network round-trip latency in milliseconds (#4542).
 *
 * Precision scales with the magnitude so a sub-millisecond LAN reply stays
 * meaningful without cluttering a slow WAN one:
 * - `< 10` → up to 2 decimals (`"0.42ms"`, `"3.5ms"`)
 * - `< 100` → up to 1 decimal (`"12.3ms"`)
 * - `>= 100` → whole milliseconds (`"238ms"`)
 *
 * Trailing zeros are dropped, so a whole-millisecond value from an older agent
 * still reads `"12ms"`. A positive value that would round to zero reads
 * `"<0.01ms"` rather than a misleading `"0ms"`. Missing, negative or
 * non-finite input reads `"—"`. Locale-formatted like the other numbers here.
 */
export function formatLatencyMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms > 0 && ms < 0.005) return `<${formatNumber(0.01, 2, 2)}ms`;
  const digits = ms < 10 ? 2 : ms < 100 ? 1 : 0;
  return `${formatNumber(ms, 0, digits)}ms`;
}

/** Options for {@link formatRelativeTime} / {@link formatRelativeAgo}. */
export interface RelativeTimeOptions {
  /**
   * Include second-level granularity for very recent times (`"5s ago"`).
   * Defaults to minute resolution, where anything under a minute reads
   * `"just now"`.
   */
  seconds?: boolean;
}

/**
 * Format a positive elapsed span (in ms) as a compact `"N<unit> ago"` label.
 *
 * The English wording (`just now`, `5m ago`, `2h ago`, `1d ago`) is deliberately
 * kept rather than switched to `Intl.RelativeTimeFormat`: the values are small
 * integers with no grouping or decimals, so locale number formatting adds nothing
 * here, while `RelativeTimeFormat`'s longer phrasing ("5 minutes ago") would
 * churn the compact status-bar/sidebar readouts and their tests for no i18n gain.
 * Negative spans (clock skew) clamp to `"just now"`.
 */
export function formatRelativeAgo(elapsedMs: number, options: RelativeTimeOptions = {}): string {
  const secs = Math.floor(Math.max(0, elapsedMs) / 1000);
  if (options.seconds) {
    if (secs < 2) return "just now";
    if (secs < 60) return `${secs}s ago`;
  }
  const mins = Math.floor(secs / 60);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Format a date to a locale-aware relative string. Recent times read as a compact
 * `"N<unit> ago"` (see {@link formatRelativeAgo}); anything a week or more in the
 * past falls back to a locale-formatted absolute date.
 */
export function formatRelativeTime(dateString: string, options: RelativeTimeOptions = {}): string {
  const date = new Date(dateString);
  const diffMs = clock.now() - date.getTime();
  const diffDays = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  if (diffDays >= 7) return date.toLocaleDateString(resolveUiLocale());
  return formatRelativeAgo(diffMs, options);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Six months as `ls -l` counts them: half a mean Gregorian year. */
const SIX_MONTHS_MS = (365.2425 / 2) * DAY_MS;

/**
 * Format a date as a column-width age label for the file list (#5623): `"now"`,
 * `"5m"`, `"3h"`, `"2d"` within a week, then the localized month + day for
 * about the last six months (across a new year too), and month + year before
 * that, so two old files stay apart. Like `ls -l`, it decides by age, not by
 * calendar year (#10045). Pair it with {@link formatAbsoluteTime} as the
 * tooltip. Returns an empty string for a missing or unparseable input; a time
 * up to a day ahead (clock skew) reads `"now"`, one further ahead month + year.
 */
export function formatCompactAge(dateString: string, now: number = clock.now()): string {
  if (!dateString) return "";
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "";
  const ageMs = now - date.getTime();
  const locale = resolveUiLocale();
  // A date more than a day ahead is a wrong mtime, not clock skew: date it.
  if (ageMs < -DAY_MS) {
    return date.toLocaleDateString(locale, { month: "short", year: "numeric" });
  }
  const mins = Math.floor(Math.max(0, ageMs) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (ageMs <= SIX_MONTHS_MS) {
    return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString(locale, { month: "short", year: "numeric" });
}

/**
 * Format a date to a full, localized absolute timestamp (date + time), suitable
 * for a hover `title` next to the coarser {@link formatRelativeTime} label
 * (#2798). Returns an empty string for a missing or unparseable input so callers
 * can omit the tooltip rather than show `"Invalid Date"`.
 */
export function formatAbsoluteTime(dateString: string | null | undefined): string {
  if (!dateString) return "";
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(resolveUiLocale());
}

/** A date-like input: a `Date`, an ISO/parseable string, or epoch milliseconds. */
export type DateInput = Date | string | number;

function toValidDate(value: DateInput): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Format the time-of-day of `value` in the UI locale ({@link resolveUiLocale}),
 * e.g. `6:05:07 PM` in `en-US` or `18:05:07` in `de-DE` (#4374). Returns an empty
 * string for an unparseable input so callers can choose their own fallback.
 */
export function formatClockTime(value: DateInput): string {
  const date = toValidDate(value);
  return date ? date.toLocaleTimeString(resolveUiLocale()) : "";
}

/**
 * The time of day of `value` as `HH:MM:SS`: the clock of the Services, which the
 * backend's "Try 3 of 10 at 14:32:08" uses too, so one line has one clock (#6117).
 */
export function formatServiceClock(value: DateInput): string {
  const date = toValidDate(value);
  if (!date) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * The time of day of `value` as `HH:MM`, as {@link formatDayTime} writes it;
 * `HH:MM:SS` with `seconds`.
 */
export function formatTimeOfDay(value: DateInput, seconds = false): string {
  const date = toValidDate(value);
  if (!date) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const minute = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return seconds ? `${minute}:${pad(date.getSeconds())}` : minute;
}

/**
 * Options for {@link formatLogTime}. Typed via an intersection because the
 * project's TS `lib` predates `fractionalSecondDigits` (ES2021), which every
 * supported webview implements.
 */
const LOG_TIME_OPTIONS: Intl.DateTimeFormatOptions & { fractionalSecondDigits?: 1 | 2 | 3 } = {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hourCycle: "h23",
};

/**
 * Format the time-of-day of `value` for a log row: 24-hour `HH:MM:SS` plus
 * milliseconds, with the UI locale's separators ({@link resolveUiLocale}), e.g.
 * `18:05:07.123` in `en-US` and `de-DE` (#4536). Log rows need sub-second
 * precision and a fixed width, which {@link formatClockTime} lacks. Returns an
 * empty string for an unparseable input.
 */
export function formatLogTime(value: DateInput): string {
  const date = toValidDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat(resolveUiLocale(), LOG_TIME_OPTIONS).format(date);
}

/**
 * Format a compact date (short weekday, day, short month) in the UI locale,
 * e.g. `Fri, Jun 5` in `en-US` or `Fr., 5. Juni` in `de-DE` (#4374). Returns an
 * empty string for an unparseable input.
 */
export function formatShortDate(value: DateInput): string {
  const date = toValidDate(value);
  if (!date) return "";
  return date.toLocaleDateString(resolveUiLocale(), {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/**
 * Format a calendar date (day, short month, year) in the UI locale, e.g.
 * `Dec 8, 2026` in `en-US` or `8. Dez. 2026` in `de-DE` (#6968). Returns an
 * empty string for a missing or unparseable input.
 */
export function formatCalendarDate(value: DateInput | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const date = toValidDate(value);
  if (!date) return "";
  return date.toLocaleDateString(resolveUiLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * The one date-and-time format for "when" facts shown side by side (#7040):
 * build date, last update check, a backup's creation time. Day, short month,
 * year and minutes in the UI locale, e.g. `Dec 9, 2026, 1:14 AM` in `en-US` or
 * `9. Dez. 2026, 01:14` in `de-DE` — the month is a word, so `12/9` vs `9/12`
 * never needs guessing. Returns an empty string for a missing or unparseable
 * input so the caller can hide the line instead of showing `"Invalid Date"`.
 */
export function formatDateTime(value: DateInput | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const date = toValidDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat(resolveUiLocale(), DATE_TIME_OPTIONS).format(date);
}

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/**
 * Format a build timestamp (#5652) in {@link formatDateTime}'s one format, so
 * the build date reads like the "Last checked" time next to it (#7040). The raw
 * UTC time stays in the row's tooltip and in "Copy build info".
 */
export function formatBuildDate(value: DateInput | null | undefined): string {
  return formatDateTime(value);
}

/**
 * Name a day offset from today in the UI locale — `0` → "today", `1` →
 * "tomorrow", `-1` → "yesterday" (`heute`/`morgen`/`gestern` in `de-DE`), and
 * "in N days" beyond that (#4374). Uses `Intl.RelativeTimeFormat` so the word
 * always matches the locale of any date it is shown next to.
 */
export function formatRelativeDay(days: number): string {
  return new Intl.RelativeTimeFormat(resolveUiLocale(), { numeric: "auto" }).format(days, "day");
}

/**
 * When something happens or happened, to the minute, in the one format every
 * schedule and run history uses (#6024): `today 02:00`, `yesterday 02:00`,
 * `tomorrow 02:00`, else `Thu, Oct 1 02:00`, with the year when it is not this
 * one. Days and dates are rendered in the UI locale (#4374), the time as `HH:MM`
 * like the time a schedule is set to. Empty for an unparseable input.
 * `seconds` adds them (`today 02:00:41`), for times that share a minute (#6214).
 */
export function formatDayTime(
  value: DateInput,
  now: Date = new Date(),
  { seconds = false }: { seconds?: boolean } = {}
): string {
  const date = toValidDate(value);
  if (!date) return "";
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(date) - dayStart(now)) / (24 * 60 * 60 * 1000));
  const day =
    Math.abs(days) <= 1
      ? formatRelativeDay(days)
      : date.getFullYear() === now.getFullYear()
        ? formatShortDate(date)
        : date.toLocaleDateString(resolveUiLocale(), {
            year: "numeric",
            month: "short",
            day: "numeric",
          });
  return `${day} ${formatTimeOfDay(date, seconds)}`;
}

/** Truncate string with ellipsis (default max length 60). */
export function truncate(str: string, maxLength = 60): string {
  if (str.length <= maxLength) return str;
  return str.slice(0, maxLength - 1) + "\u2026";
}
