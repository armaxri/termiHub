import type { ProgressTone } from "@/components/ui/Progress";
import type { AppSettings } from "@/types/connection";
import { useProjectedSettings } from "@/store/useProjectedSettings";

/**
 * Severity mapping for monitoring percentages (CPU, memory, disk, swap, and
 * per-core CPU). One scale, read from Settings ▸ Monitoring (#9205): the
 * status-bar chips, the host menu's usage and per-core bars, the legend under
 * them and the background-host alerts (#9206) all colour a reading the same.
 */
export type Severity = "normal" | "warning" | "critical";

/** Where a reading turns amber and where it turns red, in percent. */
export interface SeverityThresholds {
  /** A reading at or above this is a warning (amber). */
  warning: number;
  /** A reading at or above this is critical (red). */
  critical: number;
}

/**
 * Default warning threshold (#5563, #9205). The status bar is ambient chrome:
 * colour there must flag something actionable, or users learn to ignore it. A
 * disk at 78% or swap at 82% on an idle Mac is normal, so readings stay plain
 * and are coloured only near exhaustion, in the chip and in the menu alike.
 */
export const DEFAULT_MONITORING_WARN_PERCENT = 90;
/** Default critical threshold (#5563, #9205). */
export const DEFAULT_MONITORING_CRITICAL_PERCENT = 95;
/** Smallest threshold Settings accepts. */
export const MIN_MONITORING_PERCENT = 1;
/** Largest threshold Settings accepts. */
export const MAX_MONITORING_PERCENT = 100;

/** The built-in scale: amber from 90%, red from 95%. */
export const DEFAULT_SEVERITY_THRESHOLDS: SeverityThresholds = {
  warning: DEFAULT_MONITORING_WARN_PERCENT,
  critical: DEFAULT_MONITORING_CRITICAL_PERCENT,
};

/** A stored threshold as a whole percentage in 1–100, or `fallback`. */
function thresholdOr(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_MONITORING_PERCENT, Math.max(MIN_MONITORING_PERCENT, Math.round(value)));
}

/**
 * The scale the settings ask for (#9205). A critical threshold below the
 * warning one is raised to it, so red never starts before amber.
 */
export function resolveSeverityThresholds(
  settings: Pick<AppSettings, "monitoringWarnPercent" | "monitoringCriticalPercent">
): SeverityThresholds {
  const warning = thresholdOr(settings.monitoringWarnPercent, DEFAULT_MONITORING_WARN_PERCENT);
  const critical = thresholdOr(
    settings.monitoringCriticalPercent,
    DEFAULT_MONITORING_CRITICAL_PERCENT
  );
  return { warning, critical: Math.max(warning, critical) };
}

/** The severity scale from the projected settings (#9205). */
export function useSeverityThresholds(): SeverityThresholds {
  const { monitoringWarnPercent, monitoringCriticalPercent } = useProjectedSettings();
  return resolveSeverityThresholds({ monitoringWarnPercent, monitoringCriticalPercent });
}

/** Map a 0–100 percentage to its severity band on `thresholds` (#9205). */
export function severity(
  value: number,
  thresholds: SeverityThresholds = DEFAULT_SEVERITY_THRESHOLDS
): Severity {
  if (value >= thresholds.critical) return "critical";
  if (value >= thresholds.warning) return "warning";
  return "normal";
}

/** The shared bar's tone for a severity band (#8079): normal is the accent. */
const SEVERITY_TONE: Record<Severity, ProgressTone> = {
  normal: "accent",
  warning: "warning",
  critical: "critical",
};

/** The bar tone for a 0–100 percentage in the host menu (#8079, #9205). */
export function severityTone(
  value: number,
  thresholds: SeverityThresholds = DEFAULT_SEVERITY_THRESHOLDS
): ProgressTone {
  return SEVERITY_TONE[severity(value, thresholds)];
}

/**
 * Tolerance for float noise just outside 0–100 (e.g. `100.0000001`), which is
 * clamped rather than rejected.
 */
const PERCENT_TOLERANCE = 0.5;

/**
 * Sanitise a monitoring percentage for display (#6391). A value that is not a
 * finite number, or lies clearly outside 0–100, is a collector/parse bug on the
 * monitored host, not a real reading: it returns `null` so the status bar shows
 * "—" instead of e.g. "Disk 26552424%" in red. Values within float noise of
 * the range are clamped into it.
 */
export function validPercent(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  if (value < -PERCENT_TOLERANCE || value > 100 + PERCENT_TOLERANCE) return null;
  return Math.min(100, Math.max(0, value));
}

/** Status-bar text for a percentage: `"42%"`, or `"—"` when invalid (#6391). */
export function formatStatusPercent(value: number): string {
  const pct = validPercent(value);
  return pct === null ? "—" : `${pct.toFixed(0)}%`;
}

/**
 * Status-bar severity for a possibly-invalid percentage (#6391): an invalid
 * reading is never coloured, since it says nothing about exhaustion.
 */
export function statusStatSeveritySafe(
  value: number,
  thresholds: SeverityThresholds = DEFAULT_SEVERITY_THRESHOLDS
): Severity {
  const pct = validPercent(value);
  return pct === null ? "normal" : severity(pct, thresholds);
}
