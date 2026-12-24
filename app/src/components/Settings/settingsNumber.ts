/**
 * Shared helpers for the compact numeric settings controls (#5843):
 * {@link DefaultNumberInput} and {@link SettingsNumberInput}.
 */

import { resolveUiLocale } from "@/utils/locale";

/** Number of digits after the decimal point in `n`'s plain string form. */
function decimals(n: number): number {
  return String(n).split(".")[1]?.length ?? 0;
}

const formatters = new Map<string, Intl.NumberFormat>();

/** A cached plain-number formatter (no grouping, Latin digits) for `locale` and `places`. */
function settingFormatter(locale: string, places: number): Intl.NumberFormat {
  const key = `${locale}|${places}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, {
      useGrouping: false,
      numberingSystem: "latn",
      minimumFractionDigits: places,
      maximumFractionDigits: Math.min(Math.max(places, 0), 20),
    });
    formatters.set(key, f);
  }
  return f;
}

/**
 * The decimal separator numeric settings use in `locale` (#8408): "." in
 * en-US, "," in de-DE. Defaults to the UI locale ({@link resolveUiLocale}).
 */
export function settingDecimalSeparator(locale: string = resolveUiLocale()): string {
  return (
    settingFormatter(locale, 1)
      .formatToParts(1.5)
      .find((p) => p.type === "decimal")?.value ?? "."
  );
}

/**
 * Format a numeric setting for display: padded to the step's precision (a
 * line height of `1` with step `0.1` reads "1.0", like its hint) but never
 * rounding away the value's own decimals. Uses the UI locale's decimal
 * separator (#8408), so an input's value, its hint, its "Default" text and its
 * validation message always agree ("1,0" and "1,0–2,0" in de-DE). Never groups
 * digits, so the text is also valid input for {@link parseSettingNumber}.
 */
export function formatSettingNumber(
  n: number,
  step?: number,
  locale: string = resolveUiLocale()
): string {
  const places = Math.max(step === undefined ? 0 : decimals(step), decimals(n));
  return settingFormatter(locale, places).format(n);
}

/**
 * Parse the text typed into a numeric setting (#8408). Accepts a plain number
 * with "." as the decimal point, or with the locale's own decimal separator
 * (so "1,2" works in de-DE, where the field shows "1,0"). Digit grouping,
 * exponents and other text are rejected: returns `NaN` for anything else.
 */
export function parseSettingNumber(text: string, locale: string = resolveUiLocale()): number {
  const trimmed = text.trim().replace(/^\u2212/, "-");
  const sep = settingDecimalSeparator(locale);
  const normalised = sep === "." ? trimmed : trimmed.split(sep).join(".");
  if (normalised.split(".").length > 2) return NaN;
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(normalised) ? Number(normalised) : NaN;
}

/** Whether a stored numeric setting follows its default. */
export function isAtDefault(value: number | undefined, defaultValue: number): boolean {
  return value === undefined || value === defaultValue;
}

/** Narrowest numeric input, in characters, so short values still have room to edit. */
export const MIN_NUMBER_CHARS = 4;
/** Widest numeric input, in characters; an unbounded range gets this width. */
export const MAX_NUMBER_CHARS = 10;

/**
 * Width of a numeric settings input, in characters, sized to the widest value
 * its range allows (#5843): a 2-digit font size gets a short box, a 7-digit
 * scrollback a wider one, never the full column. Clamped to
 * [{@link MIN_NUMBER_CHARS}, {@link MAX_NUMBER_CHARS}].
 */
export function settingsNumberChars(min?: number, max?: number, step?: number): number {
  const bounds = [min, max].filter((n): n is number => n !== undefined && Number.isFinite(n));
  if (bounds.length === 0) return MAX_NUMBER_CHARS;
  const widest = Math.max(...bounds.map((n) => formatSettingNumber(n, step).length));
  return Math.min(Math.max(widest, MIN_NUMBER_CHARS), MAX_NUMBER_CHARS);
}

/** Merge space-separated id lists, dropping empties; `undefined` when none remain. */
export function joinIds(...ids: (string | undefined)[]): string | undefined {
  const all = ids.flatMap((id) => (id ? id.split(/\s+/) : [])).filter(Boolean);
  return all.length > 0 ? Array.from(new Set(all)).join(" ") : undefined;
}

/** Bounds and granularity a typed numeric setting must satisfy (#7136). */
export interface SettingNumberRules {
  min?: number;
  max?: number;
  /**
   * Granularity a value must match, counted from `min` (or 0). Defaults to 1,
   * i.e. whole numbers; a fractional step such as `0.1` accepts its multiples.
   */
  step?: number;
}

/** Tolerance for the floating-point step check (`1.1 / 0.1` is not exact). */
const STEP_EPSILON = 1e-9;

/** The plain-language rule a value must follow, e.g. "Enter a whole number from 8 to 32". */
export function settingNumberRule({ min, max, step }: SettingNumberRules): string {
  const whole = step === undefined || Number.isInteger(step);
  const fmt = (n: number) => formatSettingNumber(n, step);
  let range = "";
  if (min !== undefined && max !== undefined) range = ` from ${fmt(min)} to ${fmt(max)}`;
  else if (min !== undefined) range = ` of at least ${fmt(min)}`;
  else if (max !== undefined) range = ` of at most ${fmt(max)}`;
  const unit = whole ? "a whole number" : "a number";
  const granularity = step !== undefined && step !== 1 ? ` in steps of ${fmt(step)}` : "";
  return `Enter ${unit}${range}${granularity}`;
}

/**
 * Validate the text typed into a numeric setting (#7136). Returns `null` when
 * `text` is a number inside the range that matches the step, otherwise the
 * plain message from {@link settingNumberRule}. Empty text is not judged here:
 * the caller treats it as "follow the default".
 */
export function settingNumberError(text: string, rules: SettingNumberRules): string | null {
  const value = parseSettingNumber(text);
  const { min, max, step } = rules;
  const unit = step ?? 1;
  const base = min ?? 0;
  const ratio = (value - base) / unit;
  const ok =
    Number.isFinite(value) &&
    (min === undefined || value >= min - STEP_EPSILON) &&
    (max === undefined || value <= max + STEP_EPSILON) &&
    Math.abs(ratio - Math.round(ratio)) <= STEP_EPSILON * Math.max(1, Math.abs(ratio));
  return ok ? null : settingNumberRule(rules);
}
