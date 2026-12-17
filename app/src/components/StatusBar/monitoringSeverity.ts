import type { ProgressTone } from "@/components/ui/Progress";

/**
 * Severity mapping for monitoring percentages (CPU, memory, disk, swap, and
 * per-core CPU). The per-core mini-bars use {@link severityLevel}; the ambient
 * status-bar stats use the stricter {@link statusStatSeverity} (#5563).
 */
export type Severity = "normal" | "warning" | "critical";

/**
 * Map a 0–100 percentage to its severity band. Used where the value is being
 * inspected on purpose (the per-core bars in the monitoring menu), so the
 * warning band starts early.
 */
export function severityLevel(value: number): Severity {
  if (value >= MENU_CRITICAL_PERCENT) return "critical";
  if (value >= MENU_WARNING_PERCENT) return "warning";
  return "normal";
}

/** The shared bar's tone for a severity band (#8079): normal is the accent. */
const SEVERITY_TONE: Record<Severity, ProgressTone> = {
  normal: "accent",
  warning: "warning",
  critical: "critical",
};

/** The bar tone for a 0–100 percentage in the host menu (#8079). */
export function severityTone(value: number): ProgressTone {
  return SEVERITY_TONE[severityLevel(value)];
}

/** Where the host menu's bars turn amber (#6734 states it under the bars). */
export const MENU_WARNING_PERCENT = 70;
/** Where the host menu's bars turn red (#6734 states it under the bars). */
export const MENU_CRITICAL_PERCENT = 90;

/**
 * Status-bar severity (#5563). The status bar is ambient chrome: colour there
 * must flag something actionable, or users learn to ignore it. A disk at 78% or
 * swap at 82% on an idle Mac is normal, so stats stay in the muted status-bar
 * text colour and are coloured only near exhaustion.
 */
export const STATUS_STAT_WARNING_PERCENT = 90;
/** Status-bar critical threshold (#5563). */
export const STATUS_STAT_CRITICAL_PERCENT = 95;

/** Map a 0–100 percentage to its status-bar severity band (#5563). */
export function statusStatSeverity(value: number): Severity {
  if (value >= STATUS_STAT_CRITICAL_PERCENT) return "critical";
  if (value >= STATUS_STAT_WARNING_PERCENT) return "warning";
  return "normal";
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
export function statusStatSeveritySafe(value: number): Severity {
  const pct = validPercent(value);
  return pct === null ? "normal" : statusStatSeverity(pct);
}
