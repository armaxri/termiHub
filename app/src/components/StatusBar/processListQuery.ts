/**
 * Pure helpers of the process list's host query (#9208): the column-to-ranking
 * map, the on-screen filter rule and the visible line that states the cap.
 */
import type { ProcessInfo, ProcessListing, ProcessSortKey } from "@/types/monitoring";
import { matchCountLabel } from "@/utils/searchHighlight";

/** Which column the table is sorted by. */
export type SortKey = "cpu" | "mem";

/** The host-side ranking for a column: the host ranks before it caps (#9208). */
export const HOST_SORT: Record<SortKey, ProcessSortKey> = { cpu: "cpu", mem: "memory" };

/** The ranking key as the visible cap line says it. */
const RANK_LABEL: Record<ProcessSortKey, string> = { cpu: "CPU", memory: "memory" };

/**
 * `true` when `p` matches the trimmed, non-empty `filter`: its name or user
 * contains it (case insensitive) or its pid equals it. The same rule the host
 * applies (core `process_matches_filter`), used here to narrow the rows on
 * screen at once while the host is asked again.
 */
export function processMatchesFilter(p: ProcessInfo, filter: string): boolean {
  const needle = filter.toLowerCase();
  if (/^\d+$/.test(needle) && p.pid === Number(needle)) return true;
  return p.name.toLowerCase().includes(needle) || p.user.toLowerCase().includes(needle);
}

/**
 * The visible line that says what the table holds (#9208): the cap and the
 * ranking, or that every (matching) process is shown, or that the agent is too
 * old to rank by the chosen column or search the whole host.
 */
export function processListCaption(
  listing: ProcessListing,
  shown: number,
  requested: ProcessSortKey,
  filter: string
): string {
  const by = RANK_LABEL[listing.rankedBy];
  if (!listing.queryApplied) {
    const wanted =
      requested !== listing.rankedBy
        ? `rank by ${RANK_LABEL[requested]}`
        : filter
          ? "search every process"
          : null;
    const base = `Top ${listing.limit} by ${by}`;
    // The filtered count uses the one search wording (#8578).
    const filtered = filter ? `, ${matchCountLabel(shown)}` : "";
    return wanted
      ? `${base}${filtered}. Update this host's agent to ${wanted}.`
      : `${base}${filtered}.`;
  }
  if (listing.processes.length >= listing.limit) {
    return filter
      ? `${matchCountLabel(shown)}, top ${listing.limit} by ${by}.`
      : `Top ${listing.limit} processes by ${by}.`;
  }
  if (filter) return `${matchCountLabel(shown)}.`;
  return `All ${shown} processes.`;
}

/** The CPU% header's tooltip: the per-core scale the column uses (#9339). */
export const CPU_SCALE_TIP =
  "Current CPU use as a percentage of one core. It can pass 100% on multi-core hosts.";

/** Shown when a row passes 100%, so the number does not read as an error. */
const PER_CORE_NOTE = "CPU% is per core, so it can pass 100% on multi-core hosts.";

/** Shown when the host could only report `ps` averages, not current use. */
const AVERAGE_NOTE =
  "This host can't measure current use, so CPU% is an average over each process's run time.";

/**
 * The line under the caption that explains the CPU% column (#9339), or `null`
 * when nothing needs saying: the host reports averages instead of current use,
 * or a row passes 100% (the per-core scale).
 */
export function cpuColumnNote(listing: ProcessListing): string | null {
  if (listing.cpuIsAverage) return AVERAGE_NOTE;
  return listing.processes.some((p) => p.cpuPercent > 100) ? PER_CORE_NOTE : null;
}
